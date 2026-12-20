import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Alert, View, Text, StyleSheet, TouchableOpacity, Image, TextInput, FlatList, ActivityIndicator, DeviceEventEmitter, Animated, Easing, RefreshControl, Keyboard, useWindowDimensions } from 'react-native';
import Swiper from 'react-native-swiper';
import CategoryMenu from './CategoryMenu';
import BottomNavBar from './BottomNavBar';
import { useFocusEffect, useNavigation, useRoute, useIsFocused } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { getHomeStyles } from '../assets/css/Home.styles';
import { getNumColumns, normalize, normalizeVertical } from '../utils/responsive';
import { useTheme } from '../context/ThemeContext';
import { useAdSettings } from '../context/AdSettingsContext';
import { AD_SETTING_SLUGS } from '../constants/adSettingSlugs';
import { saveSharedListingFilters, loadSharedListingFilters } from '../service/sharedListingFilters';

import {
  TestIds,
  AppOpenAd,
  AdEventType,
  NativeAd,
  NativeAdView,
  NativeAsset,
  NativeAssetType,
  NativeMediaView,
} from 'react-native-google-mobile-ads';

/** Release builds: env vars must be strings or AppOpenAd.createForAdRequest throws at load time. */
const adUnitIdAppOpen = __DEV__
  ? TestIds.APP_OPEN
  : (typeof process.env.G_APP_OPEN_AD_UNIT_ID === 'string' && process.env.G_APP_OPEN_AD_UNIT_ID.length > 0
    ? process.env.G_APP_OPEN_AD_UNIT_ID
    : TestIds.APP_OPEN);

/** Native Advanced inline ads in product grid — optional G_HOME_FEED_NATIVE_AD_UNIT_ID */
const homeFeedNativeAdUnitId = __DEV__
  ? TestIds.NATIVE
  : (process.env.G_HOME_FEED_NATIVE_AD_UNIT_ID || process.env.G_MY_ADS_FEED_NATIVE_AD_UNIT_ID || TestIds.NATIVE);

/** Insert a native ad row after this many product cells */
const HOME_FEED_NATIVE_AD_EVERY_N = 6;

const appOpenAd = AppOpenAd.createForAdRequest(adUnitIdAppOpen, {
  keywords: ['education', 'shipping', 'travel'],
});

const PAGE_SIZE = 15;
const DEFAULT_FILTERS = {
  search: '',
  category: null,
  priceRange: [],
  sortBy: null,
  distance: 5,
  listingType: null,
  latitude: null,
  longitude: null,
};

const PLACEHOLDER_TEXTS = [
  'What are you looking for?',
  'Tap to search & filter',
  'Find what you need...',
  'Browse categories & filters',
];

/** Stable compare for shared listing filters (Home keeps search/category in separate state). */
function listingFiltersSignature(f) {
  if (!f || typeof f !== 'object') return '';
  return JSON.stringify({
    search: f.search ?? '',
    category: f.category ?? null,
    priceRange: Array.isArray(f.priceRange) ? f.priceRange : [],
    sortBy: f.sortBy ?? null,
    distance: f.distance ?? 5,
    listingType: f.listingType ?? null,
    latitude: f.latitude ?? null,
    longitude: f.longitude ?? null,
  });
}

/** One Native Advanced row for the home product grid — no layout until an ad successfully loads. */
const HomeFeedNativeAd = ({ styles, isDarkMode }) => {
  const [nativeAd, setNativeAd] = useState(null);
  const adRef = useRef(null);

  useEffect(() => {
    let mounted = true;
    NativeAd.createForAdRequest(homeFeedNativeAdUnitId)
      .then((ad) => {
        adRef.current = ad;
        if (!mounted) {
          try {
            ad.destroy();
          } catch (_) {}
          return;
        }
        setNativeAd(ad);
      })
      .catch((e) => {
        console.warn('Home native ad load failed:', e);
      });
    return () => {
      mounted = false;
      try {
        adRef.current?.destroy?.();
      } catch (_) {}
      adRef.current = null;
    };
  }, []);

  if (!nativeAd) {
    /* FlatList multi-column: zero-size row avoids reserved space while loading / on failure */
    return <View style={styles.nativeAdListRowHidden} collapsable />;
  }

  return (
    <View style={styles.nativeAdListRow}>
      <View style={[styles.nativeAdContainer, isDarkMode && styles.darkNativeAdContainer]}>
        <NativeAdView nativeAd={nativeAd}>
          <NativeAsset assetType={NativeAssetType.IMAGE}>
            <NativeMediaView
              style={[styles.nativeMedia, isDarkMode && styles.darkNativeMedia]}
              resizeMode="cover"
            />
          </NativeAsset>
          <NativeAsset assetType={NativeAssetType.HEADLINE}>
            <Text style={[styles.nativeHeadline, isDarkMode && styles.darkNativeHeadline]} numberOfLines={2} />
          </NativeAsset>
          <NativeAsset assetType={NativeAssetType.BODY}>
            <Text style={[styles.nativeBody, isDarkMode && styles.darkNativeBody]} numberOfLines={2} />
          </NativeAsset>
          <NativeAsset assetType={NativeAssetType.CALL_TO_ACTION}>
            <Text style={styles.nativeCtaText} />
          </NativeAsset>
        </NativeAdView>
      </View>
    </View>
  );
};

const Home = () => {
  const { isAdEnabled } = useAdSettings();
  const { isDarkMode } = useTheme();
  const { width: rawWidth, height: rawHeight } = useWindowDimensions();
  const width = Math.max(rawWidth || 375, 200);
  const height = Math.max(rawHeight || 812, 400);
  const numColumns = getNumColumns(width);
  const styles = useMemo(() => StyleSheet.create(getHomeStyles(width, height)), [width, height]);
  /** Matches `searchBarSpacer` in Home.styles (search row only) */
  const topChromeInset = useMemo(() => {
    const nv = (s) => normalizeVertical(s, height);
    return Math.max(56, nv(54));
  }, [height]);

  const navigation = useNavigation();
  const route = useRoute();
  const [filters, setFilters] = useState({});
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const placeholderOpacity = useRef(new Animated.Value(1)).current;
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [products, setProducts] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [hasInitialLoad, setHasInitialLoad] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(route.params?.filters?.category || null);
  const [search, setSearch] = useState(route.params?.filters?.search || '');
  const [showMenu, setShowMenu] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [recentSearches, setRecentSearches] = useState([]);
  const [showRecentSearches, setShowRecentSearches] = useState(false);
  const searchRef = useRef(search);
  const selectedCategoryRef = useRef(selectedCategory);

  // In Home.js, add these new state variables near the top
  const [showFilters, setShowFilters] = useState(false);
  const [activeFilterCount, setActiveFilterCount] = useState(0);

  const [showLocationPopup, setShowLocationPopup] = useState(false);
  const [hasShownInitialPopup, setHasShownInitialPopup] = useState(false);
  const locationCheckTimeout = useRef(null);

  const isFocused = useIsFocused();

  const lastScrollY = useRef(0);

  const normalizeFilters = useCallback((filters = {}) => ({
    ...DEFAULT_FILTERS,
    ...(filters || {}),
    priceRange: Array.isArray(filters?.priceRange) ? filters.priceRange : [],
  }), []);

  const [activeFilters, setActiveFilters] = useState(
    normalizeFilters(route.params?.filters)
  );
  const activeFiltersRef = useRef(activeFilters);
  useEffect(() => {
    activeFiltersRef.current = activeFilters;
  }, [activeFilters]);
  useEffect(() => {
    searchRef.current = search;
  }, [search]);
  useEffect(() => {
    selectedCategoryRef.current = selectedCategory;
  }, [selectedCategory]);

  // State for storing user location and product distances
  const [userLocation, setUserLocation] = useState(null);
  const [productDistances, setProductDistances] = useState({});

  /** Products interleaved with full-width native ad rows (multi-column FlatList uses flexBasis 100%) */
  const listData = useMemo(() => {
    const rows = [];
    const showNative = isAdEnabled(AD_SETTING_SLUGS.HOME_FEED_NATIVE);
    products.forEach((product, index) => {
      rows.push({ kind: 'product', product, key: `p-${product.id}-${index}` });
      if (showNative && (index + 1) % HOME_FEED_NATIVE_AD_EVERY_N === 0) {
        rows.push({ kind: 'ad', key: `ad-${index}` });
      }
    });
    return rows;
  }, [products, isAdEnabled]);


  // Categories data - same as CategoryMenu.js
  const categories = [
    { id: null, name: 'All', icon: 'apps', color: '#2563eb', type: 'Ion' },         // Blue
    { id: '1', name: 'Cars', icon: 'car', color: '#dc2626', type: 'MC' },           // Red
    { id: '2', name: 'Properties', icon: 'home', color: '#16a34a', type: 'Ion' },     // Green
    { id: '7', name: 'Mobiles', icon: 'mobile-alt', color: '#f59e0b', type: 'Fontisto' }, // Amber
    { id: '8', name: 'Job', icon: 'briefcase', color: '#84cc16', type: 'Ion' },   // Lime
    { id: '24', name: 'Bikes', icon: 'motorbike', color: '#8b5cf6', type: 'MC' },   // Violet
    { id: '29', name: 'Electronics & Appliances', icon: 'laptop', color: '#0ea5e9', type: 'FA5' },      // Sky blue
    { id: '39', name: 'Commercial Vehicle', icon: 'truck', color: '#f97316', type: 'FA5' },         // Orange
    { id: '42', name: 'Commercial Machinery', icon: 'cog', color: '#8b5cf6', type: 'FA5' }, // Purple
    { id: '45', name: 'Furniture', icon: 'sofa', color: '#d97706', type: 'MC' },    // Warm yellow-brown
    { id: '51', name: 'Fashion', icon: 'tshirt-crew', color: '#ec4899', type: 'MC' }, // Pink
    { id: '55', name: 'Books, Sports & Hobbies', icon: 'menu-book', color: '#14b8a6', type: 'M' },    // Teal
    { id: '61', name: 'Pets', icon: 'paw', color: '#f97316', type: 'FA5' },         // Orange
    { id: '66', name: 'Services', icon: 'tools', color: '#06b6d4', type: 'FA5' },   // Cyan
    { id: '76', name: 'Others', icon: 'dots-horizontal', color: '#6b7280', type: 'MC' },   // Gray
  ];

  const SORT_MAPPING = {
    'Relevance': null,
    'Recently Added': 'createdAt_desc',
    'Price: Low to High': 'price_asc',
    'Price: High to Low': 'price_desc'
  };

  useEffect(() => {
    if (route.params?.filters) {
      const incoming = route.params.filters;
      setActiveFilters(normalizeFilters(incoming));
      setFilters(incoming);
      setSearch(incoming.search || '');
      setSelectedCategory(incoming.category || null);
      searchRef.current = incoming.search || '';
      selectedCategoryRef.current = incoming.category || null;
      saveSharedListingFilters(normalizeFilters(incoming));
    }
    if (route.params?.products) {
      setProducts(route.params.products);
      setHasMore(false);
      setHasInitialLoad(true); // Mark as loaded when products are passed from route
    }
  }, [route.params, normalizeFilters]);

  const fetchProducts = useCallback(async (reset = false, param = null) => {
    // Prevent multiple simultaneous requests
    if (isLoading) return;
    setIsLoading(true);
    try {
      const token = await AsyncStorage.getItem('authToken');
      let apiURL = `${process.env.BASE_URL}/posts`;

      // Get location only if needed
      const location = param?.latitude ? null : await getStoredLocation();

      // Build base parameters
      const baseParams = {
        page: reset ? 1 : currentPage,
        limit: PAGE_SIZE,
        ...cleanParams(param || activeFilters) // Use activeFilters as fallback
      };

      // Convert sortBy display text to API value if needed
      if (baseParams.sortBy && typeof baseParams.sortBy === 'string') {
        baseParams.sortBy = SORT_MAPPING[baseParams.sortBy] || null;
      }

      // Only add location if it exists and wasn't already in params
      if (location && !param?.latitude) {
        baseParams.latitude = location.latitude;
        baseParams.longitude = location.longitude;
        baseParams.distance = baseParams.distance || 5;
      }

      // Create URLSearchParams correctly with array format for priceRange
      const queryParams = new URLSearchParams();

      Object.entries(baseParams).forEach(([key, value]) => {
        if (value != null && value !== '') {
          // Handle priceRange as array
          if (key === 'priceRange' && Array.isArray(value)) {
            value.forEach(item => {
              if (item !== null && item !== '') {
                queryParams.append(`${key}[]`, item);
              }
            });
          } else {
            queryParams.append(key, value);
          }
        }
      });

      apiURL += `?${queryParams.toString()}`;
      console.log('Fetching products from:', apiURL);

      const response = await fetch(apiURL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

      const jsonResponse = await response.json();

      if (!jsonResponse.data || jsonResponse.data.length === 0) {
        setProducts(reset ? [] : products);
        setHasMore(false);
        return;
      }

      if (reset) {
        setProducts(jsonResponse.data);
        setCurrentPage(1);
      } else {
        setProducts(prev => [...prev, ...jsonResponse.data]);
        setCurrentPage(prev => prev + 1);
      }

      setHasMore(jsonResponse.data.length === PAGE_SIZE);

    } catch (error) {
      console.error('Failed to load products', error);
      Alert.alert('Error', 'Failed to load products. Please try again later.');
    } finally {
      setIsLoading(false);
      setRefreshing(false);
    }
  }, [isLoading, currentPage, activeFilters, products]);

  const cleanParams = (params) => {
    return Object.entries(params).reduce((acc, [key, value]) => {
      if (value !== null && value !== undefined && value !== '') {
        if (Array.isArray(value) && value.length === 0) {
          return acc;
        }
        acc[key] = value;
      }
      return acc;
    }, {});
  };

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const run = async () => {
        const stored = await loadSharedListingFilters();
        if (cancelled) return;

        const prevSig = listingFiltersSignature({
          ...activeFiltersRef.current,
          search: searchRef.current,
          category: selectedCategoryRef.current,
        });

        if (stored && typeof stored === 'object') {
          const merged = normalizeFilters(stored);
          const nextSig = listingFiltersSignature({
            ...merged,
            search: stored.search ?? '',
            category: stored.category ?? null,
          });
          if (nextSig !== prevSig) {
            setActiveFilters(merged);
            setFilters(stored);
            setSearch(stored.search || '');
            setSelectedCategory(stored.category ?? null);
            searchRef.current = stored.search || '';
            selectedCategoryRef.current = stored.category ?? null;
            if (!route.params?.products) {
              await fetchProducts(true, cleanParams(merged));
            }
            setHasInitialLoad(true);
            return;
          }
        }

        if (!route.params?.products && !hasInitialLoad && products.length === 0) {
          await fetchProducts(true, cleanParams(activeFiltersRef.current));
          setHasInitialLoad(true);
        }
      };

      const timer = setTimeout(run, 100);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [fetchProducts, hasInitialLoad, normalizeFilters, route.params?.products, products.length])
  );

  // Modified scroll handler for pagination
  const handleScrollEndReached = useCallback(() => {
    if (!isFocused) return;
    if (!isLoading && hasMore) {
      console.log('Loading more products...');
      fetchProducts(false, {
        search: activeFilters.search,
        category: activeFilters.category,
        page: currentPage + 1,
        ...activeFilters
      });
    }
  }, [isLoading, hasMore, activeFilters, fetchProducts]);


  // Rotate placeholder text every 3 seconds with fade animation
  useEffect(() => {
    const interval = setInterval(() => {
      // Fade out
      Animated.timing(placeholderOpacity, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }).start(() => {
        // Change text
        setPlaceholderIndex((prev) => (prev + 1) % PLACEHOLDER_TEXTS.length);
        // Fade in
        Animated.timing(placeholderOpacity, {
          toValue: 1,
          duration: 300,
          useNativeDriver: true,
        }).start();
      });
    }, 3000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const checkLoginStatus = async () => {
      const token = await AsyncStorage.getItem('authToken');
      if (!token) {
        setIsLoggedIn(false);
        navigation.navigate('Login');
        return;
      }

      if (!route.params?.products) {
        let fetchParam = null;
        if (!route.params?.filters) {
          const stored = await loadSharedListingFilters();
          if (stored && typeof stored === 'object') {
            const merged = normalizeFilters(stored);
            setActiveFilters(merged);
            setFilters(stored);
            setSearch(stored.search || '');
            setSelectedCategory(stored.category ?? null);
            searchRef.current = stored.search || '';
            selectedCategoryRef.current = stored.category ?? null;
            fetchParam = merged;
          }
        }
        await fetchProducts(true, fetchParam ? cleanParams(fetchParam) : undefined);
        setHasInitialLoad(true);
      }
    };

    checkLoginStatus();
  }, []);

  const handleInputChange = (text) => {
    setSearch(text);
    searchRef.current = text;
  };

  const handleCategorySelect = (categoryId) => {
    const newFilters = {
      ...activeFilters,
      category: categoryId
    };

    setSelectedCategory(categoryId);
    selectedCategoryRef.current = categoryId;
    setActiveFilters(newFilters);
    setHasInitialLoad(false); // Reset flag to allow fresh fetch
    saveSharedListingFilters(normalizeFilters({ ...newFilters, search, category: categoryId }));

    // Fetch with new filters
    fetchProducts(true, cleanParams(newFilters));
  };

  const handleSearchPress = async () => {
    const searchTerm = search.trim();
    // Update activeFilters with the current search term
    setActiveFilters(prev => {
      const next = { ...prev, search: searchTerm };
      saveSharedListingFilters(normalizeFilters({ ...next, search: searchTerm, category: selectedCategory }));
      return next;
    });
    setHasInitialLoad(false); // Reset flag to allow fresh fetch

    const params = {
      search: searchTerm,
      ...(selectedCategory && { category: selectedCategory })
    };

    fetchProducts(true, params); // Location will be added automatically if exists
  };

  const handleRefresh = async () => {
    console.log('Handle refresh product fetch');
    setRefreshing(true);
    setHasInitialLoad(false); // Reset flag to allow fresh fetch
    fetchProducts(true, {
      ...activeFilters,
      page: 1
      // No need to manually add location here
    });
  };

  const clearSearch = () => {
    setSearch('');
    // Also clear the search in activeFilters
    setActiveFilters(prev => {
      const next = { ...prev, search: '' };
      saveSharedListingFilters(normalizeFilters({ ...next, search: '', category: selectedCategory }));
      return next;
    });
    searchRef.current = '';
    setHasInitialLoad(false); // Reset flag to allow fresh fetch
    const param = selectedCategory ? { category: selectedCategory } : {};
    fetchProducts(true, cleanParams(param));
  };

  // Function to calculate distance between two coordinates
  const calculateDistance = (lat1, lon1, lat2, lon2) => {
    const R = 6371; // Radius of the Earth in kilometers
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distance = R * c; // Distance in kilometers
    return distance;
  };

  // Function to format distance text
  const formatDistance = (distance) => {
    if (distance < 1) {
      return `${Math.round(distance * 1000)}m`;
    } else if (distance < 10) {
      return `${distance.toFixed(1)}km`;
    } else {
      return `${Math.round(distance)}km`;
    }
  };

  // Load user location on component mount
  useEffect(() => {
    const loadUserLocation = async () => {
      try {
        const locationString = await AsyncStorage.getItem('defaultLocation');
        if (locationString) {
          const location = JSON.parse(locationString);
          if (location?.latitude && location?.longitude) {
            setUserLocation(location);
          }
        }
      } catch (error) {
        console.error('Error loading user location:', error);
      }
    };
    loadUserLocation();
  }, []);

  // Calculate distances when products or user location changes
  useEffect(() => {
    if (userLocation && products.length > 0) {
      const distances = {};
      products.forEach(product => {
        if (product.latitude && product.longitude) {
          const distance = calculateDistance(
            userLocation.latitude,
            userLocation.longitude,
            parseFloat(product.latitude),
            parseFloat(product.longitude)
          );
          distances[product.id] = formatDistance(distance);
        }
      });
      setProductDistances(distances);
    }
  }, [userLocation, products]);

  // Animated Play Icon Component - defined inside Home component
  const AnimatedPlayIcon = ({ size, color }) => {
    const scale = useRef(new Animated.Value(1)).current;

    useEffect(() => {
      const pulseAnimation = Animated.loop(
        Animated.sequence([
          Animated.timing(scale, {
            toValue: 1.15,
            duration: 1200,
            easing: Easing.out(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(scale, {
            toValue: 1,
            duration: 1200,
            easing: Easing.in(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );
      pulseAnimation.start();
      return () => {
        pulseAnimation.stop();
        scale.setValue(1);
      };
    }, [scale]);

    return (
      <Animated.View style={{ transform: [{ scale }] }}>
        <Icon name="play-circle-filled" size={size} color={color} style={{ marginBottom: normalize(10, width) }} />
      </Animated.View>
    );
  };

  const renderProductItem = ({ item }) => {
    const distance = productDistances[item.id];
    // Check if product has videos
    const hasVideos = (item.has_video == true);

    return (
      <TouchableOpacity
        style={[styles.productItem, isDarkMode && styles.darkProductItem]}
        onPress={() => navigation.navigate('ProductDetails', { productDetails: item })}
      >
        <View style={styles.imageContainer}>
          {/* Add the tag container here */}
          <View style={styles.tagContainer}>
            <View style={[
              styles.productTag,
              item.status === 'pending'
                ? styles.pendingTag
                : item.type === 'rent'
                  ? styles.rentTag
                  : item.type === 'donate'
                    ? styles.donateTag
                    : styles.sellTag
            ]}>
              <Text style={styles.tagText}>
                {item.status === 'pending'
                  ? 'Pending'
                  : item.type === 'rent'
                    ? 'Rent'
                    : item.type === 'donate'
                      ? 'Donate'
                      : 'Sell'}
              </Text>
            </View>
            {/* Camera icon below tag if video exists */}
            {hasVideos && !item.images?.length == 0 && (
              <View style={styles.cameraIconBelowTag}>
                <Icon name="videocam" size={normalize(16, width)} color="#FF0000" />
              </View>
            )}
          </View>

          {/* Distance badge */}
          {distance && (
            <View style={styles.distanceBadge}>
              <Icon name="location-on" size={normalize(10, width)} color="#fff" />
              <Text style={styles.distanceText}>{distance}</Text>
            </View>
          )}

          <Swiper style={styles.swiper} showsPagination={false} autoplay autoplayTimeout={3}>
            {item.images && item.images.length > 0 ? (
              item.images.map((imageUri, index) => (
                <Image
                  key={index}
                  source={{ uri: imageUri }}
                  style={styles.productImage}
                />
              ))
            ) : (
                <View style={[styles.placeholderContainer, isDarkMode && styles.darkPlaceholderContainer]}
                >
                  {/* Show play icon if video available, otherwise show image icon */}
                  {hasVideos ? (
                    <AnimatedPlayIcon size={normalize(35, width)} color="rgba(76, 175, 79, 0.81)" />
                  ) : (
                    <Icon name="image" size={normalize(50, width)} color="#ccc" style={{ marginBottom: normalize(10, width) }} />
                  )}
                  {/* Category text below icon */}
                  <Text style={[styles.placeholderText, isDarkMode && styles.darkPlaceholderText]}>
                  {item.category?.name || 'No image available'}
                </Text>
              </View>
            )}
          </Swiper>
        </View>

        {/* Compact Text Layout */}
        <View style={styles.textContainer}>
          <Text style={[styles.productName, isDarkMode && styles.darkProductName]} numberOfLines={1}>{item.title}</Text>
          <Text style={[styles.details, isDarkMode && styles.darkDetails]} numberOfLines={2} ellipsizeMode="tail">
            {item.post_details?.description || item.description || ''}
          </Text>

          {/* Location and Distance Row */}
          <View style={styles.locationDistanceContainer}>
            <View style={styles.locationContainer}>
              <Icon name="location-on" size={normalize(12, width)} color={isDarkMode ? '#94a3b8' : '#888'} />
              <Text style={[styles.address, isDarkMode && styles.darkAddress]} numberOfLines={1}>
                {item.address || 'Address not available'}
              </Text>
            </View>
          </View>

          <View style={styles.priceAddressContainer}>
            <Text style={[styles.price, isDarkMode && styles.darkPrice]}>
              <Text style={[styles.priceText, isDarkMode && styles.darkPriceText]}>₹{item.amount ?? item.post_details?.amount ?? 'N/A'}</Text>
            </Text>
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const renderListItem = ({ item }) => {
    if (item.kind === 'ad') {
      return <HomeFeedNativeAd styles={styles} isDarkMode={isDarkMode} />;
    }
    return renderProductItem({ item: item.product });
  };

  const handleOutsidePress = () => {
    setShowRecentSearches(false);
    Keyboard.dismiss();
  };

  useEffect(() => {
    const loadListener = appOpenAd.addAdEventListener(AdEventType.LOADED, () => {
      console.log('App Open Ad loaded');
      // appOpenAd.show();
    });

    const errorListener = appOpenAd.addAdEventListener(AdEventType.ERROR, error => {
      console.log('App Open Ad failed to load:', error);
    });

    // appOpenAd.load();

    return () => {
      loadListener();
      errorListener();
    };
  }, []);

  useEffect(() => {
    const checkLocation = async () => {
      try {
        const location = await AsyncStorage.getItem('defaultLocation');
        const hasShownPopup = await AsyncStorage.getItem('hasShownLocationPopup');

        if (!location) {
          // Show immediately on first launch
          if (!hasShownPopup) {
            setShowLocationPopup(true);
            await AsyncStorage.setItem('hasShownLocationPopup', 'true');
            setHasShownInitialPopup(true);
          }
          // Show again after 5 seconds if still no location
          else {
            locationCheckTimeout.current = setTimeout(() => {
              setShowLocationPopup(true);
            }, 5000);
          }
        }
      } catch (error) {
        console.error('Error checking location:', error);
      }
    };

    checkLocation();

    return () => {
      if (locationCheckTimeout.current) {
        clearTimeout(locationCheckTimeout.current);
      }
    };
  }, []);

  const handleLocationPopupConfirm = () => {
    setShowLocationPopup(false);
    navigation.navigate('LocationPicker');
  };

  const getStoredLocation = async () => {
    try {
      const locationString = await AsyncStorage.getItem('defaultLocation');
      if (!locationString) return null;

      const location = JSON.parse(locationString);
      // Only return if we have valid coordinates
      if (location?.latitude && location?.longitude) {
        return location;
      }
      return null;
    } catch (error) {
      console.error('Error getting location:', error);
      return null;
    }
  };




  useEffect(() => {
    let count = 0;
    if (activeFilters.search) count++;
    if (activeFilters.category) count++;
    if (activeFilters.distance !== 5) count++;
    if (activeFilters.listingType !== null) count++;
    if (activeFilters.priceRange?.[0] || activeFilters.priceRange?.[1]) count++;
    if (activeFilters.sortBy) count++;
    setActiveFilterCount(count);
  }, [activeFilters]);

  // Add this function to handle filter removal
  const handleRemoveFilter = (filterType) => {
    const newFilters = { ...activeFilters };

    switch (filterType) {
      case 'search':
        newFilters.search = '';
        setSearch('');
        break;
      case 'category':
        newFilters.category = null;
        setSelectedCategory(null);
        break;
      case 'distance':
        newFilters.distance = 5;
        break;
      case 'listingType':
        newFilters.listingType = null;
        break;
      case 'priceRange':
        newFilters.priceRange = [];
        break;
      case 'sortBy':
        newFilters.sortBy = null;
        break;
    }

    setActiveFilters(newFilters);
    setHasInitialLoad(false); // Reset flag to allow fresh fetch
    {
      let snapSearch = search;
      let snapCat = selectedCategory;
      if (filterType === 'search') snapSearch = '';
      if (filterType === 'category') snapCat = null;
      saveSharedListingFilters(normalizeFilters({ ...newFilters, search: snapSearch, category: snapCat }));
    }
    fetchProducts(true, cleanParams(newFilters));
  };

  // Shown only when at least one filter is active (avoids empty strip under categories).
  const FilterBar = ({ categories }) => {
    if (activeFilterCount === 0) {
      return null;
    }
    return (
      <View style={[styles.filterBarContainer, isDarkMode && styles.darkFilterBarContainer]}>
        <View style={styles.activeFiltersContainer}>
          <Text style={[styles.activeFiltersText, isDarkMode && styles.darkActiveFiltersText]}>Filters:</Text>
          {activeFilters.search && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('search')}
            >
              <Text style={styles.filterPillText}>Search: {activeFilters.search}</Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          {activeFilters.category && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('category')}
            >
              <Text style={styles.filterPillText}>
                Category: {categories.find(c => String(c.id) === String(activeFilters.category))?.name || 'Unknown'}
              </Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          {activeFilters.distance !== 5 && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('distance')}
            >
              <Text style={styles.filterPillText}>Radius: {activeFilters.distance}km</Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          {activeFilters.listingType !== null && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('listingType')}
            >
              <Text style={styles.filterPillText}>
                Type: {activeFilters.listingType ?
                  activeFilters.listingType.charAt(0).toUpperCase() + activeFilters.listingType.slice(1) :
                  'All'}
              </Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          {(activeFilters.priceRange?.[0] || activeFilters.priceRange?.[1]) && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('priceRange')}
            >
              <Text style={styles.filterPillText}>
                Price: {activeFilters.priceRange?.[0] ? `₹${activeFilters.priceRange[0]}` : 'Any'} -
                {activeFilters.priceRange?.[1] ? `₹${activeFilters.priceRange[1]}` : 'Any'}
              </Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          {activeFilters.sortBy !== null && (
            <TouchableOpacity
              style={styles.filterPill}
              onPress={() => handleRemoveFilter('sortBy')}
            >
              <Text style={styles.filterPillText}>Sort: {activeFilters.sortBy}</Text>
              <Icon name="close" size={normalize(10, width)} color="#fff" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.quickFilterButton}
            onPress={() => {
              const resetFilters = {
                search: '',
                category: null,
                priceRange: [],
                sortBy: null,
                distance: 5,
                listingType: null,
                latitude: null,
                longitude: null,
              };
              setActiveFilters(resetFilters);
              setSearch('');
              setSelectedCategory(null);
              setHasInitialLoad(false); // Reset flag to allow fresh fetch
              saveSharedListingFilters(normalizeFilters({ ...resetFilters, search: '', category: null }));
              fetchProducts(true, cleanParams(resetFilters));
            }}
          >
            <Icon name="refresh" size={normalize(16, width)} color={isDarkMode ? '#60a5fa' : '#007bff'} />
            <Text style={[styles.quickFilterText, isDarkMode && styles.darkQuickFilterText]}>Reset All</Text>
          </TouchableOpacity>
        </View>
    </View>
    );
  };



  return (
    <View style={[styles.container, isDarkMode && styles.darkContainer]} pointerEvents="box-none">
      <FlatList
        key={numColumns}
        data={listData}
        renderItem={renderListItem}
        keyExtractor={(item) =>
          item.kind === 'ad' ? item.key : `${item.product.id}_${currentPage}`}
        numColumns={numColumns}
        style={styles.flex1}
        contentContainerStyle={styles.productList}
        ListHeaderComponent={
          <View pointerEvents="box-none">
            <View style={styles.searchBarSpacer} />
            <CategoryMenu
              onCategorySelect={handleCategorySelect}
              selectedCategory={selectedCategory}
            />
            <FilterBar categories={categories} />
            <Text style={[styles.recommendedText, isDarkMode && styles.darkRecommendedText]}>Recommended</Text>
          </View>
        }
        ListEmptyComponent={() => (
          !isLoading && <Text style={[styles.noProductsText, isDarkMode && styles.darkNoProductsText]}>No products found</Text>
        )}
        ListFooterComponent={
          hasMore && (
            <ActivityIndicator
              size="large"
              color={isDarkMode ? '#60a5fa' : '#007bff'}
              style={styles.loaderBottom}
            />
          )
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            progressViewOffset={topChromeInset}
            tintColor={isDarkMode ? '#60a5fa' : '#007bff'}
            // Android: never pass undefined/empty colors — native SwipeRefreshLayout crashes (length=0; index=0).
            colors={isDarkMode ? ['#60a5fa'] : ['#007bff']}
          />
        }
        onEndReached={handleScrollEndReached}
        onEndReachedThreshold={0.5}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={handleOutsidePress}
        removeClippedSubviews={true}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={21}
      />
      {/* Search row (fixed under status bar); list scrolls under with spacer */}
      <View
        style={[styles.searchContainer, isDarkMode && styles.darkSearchContainer]}
        pointerEvents="box-none"
      >
        <View style={styles.searchRow}>
          <TouchableOpacity
            style={[styles.searchInputWrapper, isDarkMode && styles.darkSearchInputWrapper]}
            onPress={() => navigation.navigate('FilterScreen', {
              initialFilters: { ...activeFilters, search, category: selectedCategory }
            })}
            activeOpacity={0.7}
          >
            <Icon name="search" size={normalize(18, width)} color={isDarkMode ? '#94a3b8' : '#888'} style={styles.searchIcon} />
            {search ? (
              <Text style={[styles.searchDisplayText, isDarkMode && styles.darkSearchDisplayText]} numberOfLines={1}>
                {search}
              </Text>
            ) : (
              <Animated.Text
                style={[styles.searchDisplayText, styles.searchPlaceholder, isDarkMode && styles.darkSearchDisplayText, { opacity: placeholderOpacity }]}
                numberOfLines={1}
              >
                {PLACEHOLDER_TEXTS[placeholderIndex]}
              </Animated.Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
      <BottomNavBar navigation={navigation} />
      {showLocationPopup && (
        <View style={styles.popupOverlay}>
          <View style={[styles.popupContainer, isDarkMode && styles.darkPopupContainer]}>
            <Text style={[styles.popupTitle, isDarkMode && styles.darkPopupTitle]}>Location Required</Text>
            <Text style={[styles.popupMessage, isDarkMode && styles.darkPopupMessage]}>
              Please set your location to find products near you
            </Text>
            <TouchableOpacity
              style={styles.popupButton}
              onPress={handleLocationPopupConfirm}
            >
              <Text style={styles.popupButtonText}>Set Location</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
};

export default Home;
